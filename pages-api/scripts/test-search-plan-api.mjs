import assert from 'node:assert/strict';
import worker from '../worker/model-api.js';

const origin = 'https://yagiharuka.github.io';
const post = (body, source = origin, operation = 'search-plan') => new Request('https://test.invalid/api/'+operation, {
  method: 'POST', headers: { Origin: source, 'Content-Type': 'text/plain' }, body,
});
const question = '親の所得に応じて返す奨学金の金額を変えられますか';
let modelCalls = 0;
let mode = 'valid';
const env = {
  CLOUDFLARE_WORKERS_PLAN: 'free',
  AI: { async run(model, payload) {
    modelCalls++;
    assert.equal(model, '@cf/openai/gpt-oss-120b');
    const input = JSON.parse(payload.messages[1].content);
    assert.equal(input.question ?? input.proposed_question, question);
    assert.equal(payload.max_tokens, input.candidates ? 2048 : 2560);
    assert.equal(payload.reasoning_effort,input.candidates ? 'low' : 'medium');
    assert.equal(payload.response_format.type,'json_object');
    if (mode === 'error') throw Error('transient');
    if (mode === 'quota') throw Error('daily neuron quota exceeded');
    if (mode === 'shared') {
      assert.deepEqual(input.question_pool, [[longQuestion]]);
      assert(!Object.hasOwn(input.candidates[0], 'question'));
      assert.deepEqual(input.candidates.map(row=>row.question_ref??row.question), [1,1,['授業料免除について伺います。']]);
      assert.notEqual(input.candidates[0].answer[0],input.candidates[1].answer[0]);
      assert.match(payload.messages[0].content,/question_ref .*質問番号/);
      assert.match(payload.messages[0].content,/"evidence"/);
      assert.equal(payload.messages[1].content.split(longQuestion).length,2);
      return { response: { decisions: {'1':'direct','2':'related','3':'reject'}, evidence: {'1':[1,1],'2':[1,1],'3':[1,1]} } };
    }
    if (mode === 'partial') {
      return { response: { decisions: {'1':'uncertain','2':'invalid'} } };
    }
    if (mode === 'passages') {
      assert.deepEqual(input.candidates[0].question, ['奨学金の所得連動返還について伺います。']);
      assert.deepEqual(input.candidates[0].answer, ['所得に連動して毎月の返還額が変わります。']);
      assert.equal(typeof input.candidates[3].question, 'string');
      return { response: { decisions: {'1':'direct','2':'related','3':'reject','4':'direct'},
        evidence: {'1':[1,1],'2':[1,2],'3':[1,1],'4':[1,1],'999':[1,1]} } };
    }
    if (input.candidates) {
      assert.equal(input.candidates[0].answer, '所得に連動して毎月の返還額が変わります。');
      return { response: { decisions: {'1':'direct','999':'direct'} } };
    }
    return { response: { anchor:'奨学金', focus:'所得連動見直し', broad_focus:'返還',
      alternate_anchor:'貸与型奨学金', alternate_focus:'返還月額',
      official_term:'所得連動返還型奨学金制度', context:['卒業後','<script>'] } };
  } },
};

assert.equal((await worker.fetch(post(question,'https://example.org'),env)).status,403);
assert.equal((await worker.fetch(post('大'.repeat(5000)),env)).status,413);
assert.equal((await worker.fetch(post(question),{...env,CLOUDFLARE_WORKERS_PLAN:'paid'})).status,503);
assert.equal(modelCalls,0);
const result = await worker.fetch(post(question),env);
assert.equal(result.headers.get('Access-Control-Allow-Origin'),origin);
assert.equal(result.headers.get('Cache-Control'),'no-store');
assert.deepEqual(await result.json(),{status:'ready',queries:['奨学金 所得連動','奨学金 返還','所得連動返還型奨学金制度'],subject:'奨学金',aliases:['貸与型奨学金','所得連動返還型奨学金制度'],context:['所得連動','返還','返還月額','卒業後']});
assert.equal(modelCalls,1);
mode='error';
assert.equal((await worker.fetch(post(question),env)).status,503);
assert.equal(modelCalls,2,'Planning must not retry an upstream failure');
const candidates = [
  {id:'1',question:'奨学金の所得連動返還について伺います。',answer:'所得に連動して毎月の返還額が変わります。'},
  {id:'2',question:'授業料免除について伺います。',answer:'授業料の減免を進めます。'},
];
const review = (rows, source = origin) => post(JSON.stringify({question,candidates:rows}),source,'search-pairs');
mode='valid';
assert.equal((await worker.fetch(review(candidates,'https://example.org'),env)).status,403);
assert.equal((await worker.fetch(review(Array.from({length:25},(_,i)=>({...candidates[0],id:String(i+1)}))),env)).status,400);
assert.equal((await worker.fetch(review([{...candidates[0],answer:'大'.repeat(581)}]),env)).status,400);
assert.equal(modelCalls,2);
assert.deepEqual(await (await worker.fetch(review(candidates),env)).json(),{status:'ready',decisions:{'1':'direct','2':'uncertain'},checked:1,pending:['2']});
assert.equal(modelCalls,3);
const withRanges = row => ({...row,question_ranges:[[0,row.question.length]],answer_ranges:[[0,row.answer.length]]});
const optedIn = [withRanges(candidates[0]),withRanges(candidates[1]),
  withRanges({...candidates[0],id:'3'}),{...withRanges({...candidates[0],id:'4'}),question_ranges:[[0,999]]}];
mode='passages';
assert.deepEqual(await (await worker.fetch(review(optedIn),env)).json(),
  {status:'ready',decisions:{'1':'direct','2':'related','3':'reject','4':'direct'},evidence:{'1':[1,1]},checked:4});
assert.equal(modelCalls,4);
const longQuestion='卒業して貸与型奨学金を返済している人の負担軽減と制度の見直しについて質問します。'.repeat(7);
const sharedRows=[
  withRanges({...candidates[0],question:longQuestion}),
  withRanges({id:'2',question:longQuestion,answer:'低所得者には返還を猶予する仕組みがあります。'}),
  withRanges({...candidates[1],id:'3'}),
];
mode='shared';
assert.deepEqual(await (await worker.fetch(review(sharedRows),env)).json(),
  {status:'ready',decisions:{'1':'direct','2':'related','3':'reject'},evidence:{'1':[1,1],'2':[1,1]},checked:3});
assert.equal(modelCalls,5);
mode='partial';
assert.deepEqual(await (await worker.fetch(review([...candidates,{...candidates[1],id:'3'}]),env)).json(),
  {status:'ready',decisions:{'1':'uncertain','2':'uncertain','3':'uncertain'},checked:1,pending:['2','3']});
assert.equal(modelCalls,6);
mode='quota';
assert.deepEqual(await (await worker.fetch(post(question),env)).json(),{status:'quota_exhausted'});
assert.deepEqual(await (await worker.fetch(post(question),env)).json(),{status:'quota_exhausted'});
assert.deepEqual(await (await worker.fetch(review(candidates),env)).json(),{status:'quota_exhausted'});
assert.equal(modelCalls,7);
console.log('Search plan endpoint, single model attempt, CORS and repeat quota stop passed.');
