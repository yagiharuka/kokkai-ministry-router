import assert from 'node:assert/strict';
import worker from '../worker/model-api.js';

const origin = 'https://yagiharuka.github.io';
const post = (body, source = origin) => new Request('https://test.invalid/api/search-plan', {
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
    assert.equal(JSON.parse(payload.messages[1].content).question, question);
    assert.equal(payload.max_tokens, 2048);
    assert.equal(payload.reasoning_effort,'low');
    assert.equal(payload.response_format.type,'json_object');
    if (mode === 'error') throw Error('transient');
    if (mode === 'quota') throw Error('daily neuron quota exceeded');
    return { response: { alternatives: [
      {subject:'奨学金',issue:'所得連動返還'},
      {subject:'貸与型奨学金',issue:'返還月額'},
    ], context:['卒業後','<script>'] } };
  } },
};

assert.equal((await worker.fetch(post(question,'https://example.org'),env)).status,403);
assert.equal((await worker.fetch(post('大'.repeat(5000)),env)).status,413);
assert.equal((await worker.fetch(post(question),{...env,CLOUDFLARE_WORKERS_PLAN:'paid'})).status,503);
assert.equal(modelCalls,0);
const result = await worker.fetch(post(question),env);
assert.equal(result.headers.get('Access-Control-Allow-Origin'),origin);
assert.equal(result.headers.get('Cache-Control'),'no-store');
assert.deepEqual(await result.json(),{status:'ready',queries:['奨学金 所得連動返還','貸与型奨学金 返還月額'],context:['卒業後']});
assert.equal(modelCalls,1);
mode='error';
assert.equal((await worker.fetch(post(question),env)).status,503);
assert.equal(modelCalls,2,'Planning must not retry an upstream failure');
mode='quota';
assert.deepEqual(await (await worker.fetch(post(question),env)).json(),{status:'quota_exhausted'});
assert.deepEqual(await (await worker.fetch(post(question),env)).json(),{status:'quota_exhausted'});
assert.equal(modelCalls,3);
console.log('Search plan endpoint, single model attempt, CORS and repeat quota stop passed.');
