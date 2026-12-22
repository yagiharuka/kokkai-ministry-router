import assert from 'node:assert/strict';
import { makePlan, reviewCandidates } from '../worker/routing-core.mjs';
import { contiguousMeetings, retrieveFastAssignments } from '../worker/fast-retrieval.mjs';

const speech = (order, question, text, issue = 'm1') => ({
  issueID: issue, speechID: `${issue}_${order}`, speechOrder: order, date: '2025-05-20', nameOfMeeting: '文教委員会',
  speakerGroup: question ? '会派' : '', speakerPosition: question ? '' : '文部科学大臣',
  speech: text, speechURL: `https://kokkai.ndl.go.jp/txt/${issue}/${order}`,
});
const q = speech(1, true, '教員の長時間労働を是正すべきではないか、伺います。');
const a = speech(2, false, '教員の長時間労働を減らすため支援員を配置します。');
const other = speech(4, false, '教員の研修内容についてお答えします。');
const plan = makePlan('教員の長時間労働を是正すべきではないか');
const split = contiguousMeetings([other, a, q, q]);
assert.deepEqual(split.map(m => m.speechRecord.map(s => s.speechOrder)), [[1, 2], [4]]);
const reviewed = reviewCandidates(split, plan);
assert.equal(reviewed.length, 1);
assert.equal(reviewed[0].url, a.speechURL, 'A missing question must never attach a later answer to an earlier question');
assert.equal(reviewCandidates(contiguousMeetings([q, other]), plan).length, 0);
assert.equal(reviewCandidates(contiguousMeetings([q, { ...a, issueID: 'm2' }]), plan).length, 0);
assert.equal(contiguousMeetings([{ ...q, speechOrder: null }]).length, 0);

const calls = [];
plan.queries = ['教員 長時間労働', '教師 勤務時間'];
const full = { issueID: 'm1', date: q.date, nameOfMeeting: q.nameOfMeeting, speechRecord: [q, a] };
const result = await retrieveFastAssignments(plan, async (path, params) => {
  calls.push({ path, ...params });
  if (path === 'speech') return { speechRecord: params.any === plan.queries[0] ? [q] : [a], nextRecordPosition: 101 };
  return { meetingRecord: [full] };
});
assert.equal(calls.length, 3, 'A thin non-empty sample must still try the alternate wording within the request budget');
assert.equal(calls.filter(c => c.path === 'speech').length, 2);
assert.equal(calls.filter(c => c.path === 'meeting')[0].maximumRecords, '10');
assert.ok(calls.filter(c => c.path === 'speech').every(c => c.from === '2001-01-01'));
assert.equal(result.review_candidates.length, 1);
assert.deepEqual(result.shares, [], 'Retrieval alone must not assign a ministry');
assert.equal(result.search_limited, true);
assert.equal(result.full_meetings, 1);
const excluded = await retrieveFastAssignments(plan, async () => ({ speechRecord: [q, a] }), '2020-01-01', { includeOlder: true, excludeMeetings: ['m1'], maxRequests: 2 });
assert.equal(excluded.review_candidates.length, 0);
assert.equal(excluded.requests_used, 2);
const failed = await retrieveFastAssignments(plan, async () => { throw new Error('source unavailable'); });
assert.equal(failed.partial, true);
assert.equal(failed.review_candidates.length, 0);

const broad = Array.from({length:18}, (_,i) => { const m='wide'+(i%3); return [speech(i*2+1,true,'教員の長時間労働の是正について伺います。',m),speech(i*2+2,false,'教員の長時間労働を改善します。',m)]; }).flat();
const wideCalls=[]; const wide=await retrieveFastAssignments(plan,async(path,p)=>{wideCalls.push(path);return {speechRecord:broad};});
assert.equal(wide.requests_used,1,'Enough adjacent turns in multiple meetings must not trigger full downloads');
assert.equal(wide.retrieved_cases,18);
assert.equal(wide.selection_runs,1,'A sufficient unchanged source pool must be scored once, including the final return');
assert.ok(Number.isFinite(wide.selection_ms) && wide.selection_ms >= 0);
assert.deepEqual(wide.review_candidates,reviewCandidates(contiguousMeetings(broad),plan,96),'Reusing a sample must preserve every selected candidate and its order');
assert.deepEqual(wideCalls,['speech']);
const multi=await retrieveFastAssignments(plan,async(path,p)=>path==='speech'?{speechRecord:[q]}:{meetingRecord:[full,{...full,issueID:'m2',speechRecord:[speech(1,true,q.speech,'m2'),speech(2,false,a.speech,'m2')]}]});
assert.equal(multi.full_meetings,2,'A single full-output request can add multiple meetings');
assert.equal(multi.retrieved_cases,2);
const newlyFound = {...full,issueID:'additional',speechRecord:[speech(1,true,q.speech,'additional'),speech(2,false,a.speech,'additional')]};
const progressiveCalls=[];
const progressive=await retrieveFastAssignments(plan,async(path,p)=>{
  progressiveCalls.push({path,...p});
  if(path==='meeting')return {meetingRecord:[full]};
  return {speechRecord:p.any===plan.queries[0]?[q,a]:newlyFound.speechRecord};
});
assert.equal(progressive.retrieved_cases,2,'The second expression can add actual turns even when the first already returned a valid pair');
assert.equal(progressive.requests_used,3);
assert.equal(progressive.review_candidates.some(r=>r.case_id.startsWith('additional:')),true);
assert.equal(progressive.selection_runs,3,'Each newly retrieved pool must be rescored, without repeating the final sample');
console.log('Contiguous-turn safety, consolidated retrieval, source deduplication and bounded expansion checks passed.');


// All-empty literal searches can leave a budgeted request unused. Retrieve
// full turns via three compact facets without modifying the scoring plan.
const ev = makePlan('マンション共用部への電気自動車充電設備設置の合意形成を支援すべきではないか。');
const evQuestion = speech(56, true, 'マンションへの電動車の充電設備設置について、管理組合の合意形成をどう支援しますか。');
const evAnswer = { ...speech(57, false, '区分所有マンションで充電設備を設置する際の合意形成に、管理組合が使える事例を公開しています。'), speakerPosition: '国土交通省住宅局長' };
const evCalls = [];
const evFetch = async (path, parameters) => {
  evCalls.push([path, parameters.any, parameters.maximumRecords]);
  return path === 'meeting' ? { meetingRecord: [{ ...full, speechRecord: [evQuestion, evAnswer] }] } : {numberOfRecords: 0, speechRecord: []};
};
const evBefore = await retrieveFastAssignments(ev, evFetch);
assert.equal(evBefore.review_candidates.length, 0);
assert.equal(evBefore.requests_used, 2);
evCalls.length = 0;
const evAfter = await retrieveFastAssignments(ev, evFetch, undefined, { compactOnEmpty: true });
assert.deepEqual(evCalls, [
  ['speech','マンション共用部 電気自動車充電設備設置','100'],
  ['speech','電気自動車充電設備設置','100'],
  ['meeting','マンション 充電 合意形成','10'],
]);
assert.equal(evAfter.requests_used, 3);
assert.equal(evAfter.review_candidates[0].url, evAnswer.speechURL);
assert.equal(evAfter.review_candidates[0].ministry, '国土交通省');
assert.deepEqual(evAfter.shares, [], 'A recovered candidate alone never votes');
evCalls.length = 0;
await retrieveFastAssignments(ev, evFetch, undefined, { compactOnEmpty: true, maxRequests: 2 });
assert.equal(evCalls.length, 2);
evCalls.length = 0;
await retrieveFastAssignments(plan, evFetch, undefined, { compactOnEmpty: true });
assert.equal(evCalls.length, 3, 'A thin multi-facet query uses its last request to restore complete turns');
assert.ok(evCalls.every(call => call[1].includes('長時間') && call[1].includes('教員')));
let erroneousCalls = 0;
const noRetryOnError = await retrieveFastAssignments(ev, async () => {
  if (++erroneousCalls === 1) throw new Error('upstream failure');
  return { numberOfRecords: 0, speechRecord: [] };
}, undefined, { compactOnEmpty: true });
assert.equal(noRetryOnError.requests_used, 2);
assert.deepEqual(noRetryOnError.errors, ['upstream failure']);
const seenNonempty = [];
await retrieveFastAssignments(ev, async (path, p) => {
  seenNonempty.push(p.any);
  return {numberOfRecords: 1, speechRecord: []};
}, undefined, { compactOnEmpty: true });
assert.equal(seenNonempty.length, 2);
const multipleTokensWithoutTail = { ...ev, groups: ev.groups.map((g, i) => i === 1 ? {...g,parts:['電気','自動車','二輪','小型','車両']} : g) };
const unrelated = await retrieveFastAssignments(multipleTokensWithoutTail, async () => ({numberOfRecords: 0, speechRecord: []}), undefined, {compactOnEmpty:true});
assert.equal(unrelated.requests_used, 2);
const malformed = await retrieveFastAssignments(ev, async () => ({}), undefined, {compactOnEmpty:true});
assert.equal(malformed.requests_used, 2, 'Missing count is not a verified empty search');

console.log('Bounded all-empty compound-query recovery checks passed.');

const focusedQuestion = '賃上げ税制のEBPMを進めるべき';
const focusedPlan = makePlan(focusedQuestion);
const noisy = Array.from({length:30}, (_, i) => {
  const order = 2 * i + 1, issue = 'general-' + i % 3;
  return [speech(order, true, '賃上げ税制のEBPMについて伺います。', issue),
    speech(order + 1, false, '賃上げ税制では控除率の仕組みを説明いたします。', issue)];
}).flat();
const policyQuestion = speech(109, true, '賃上げ促進税制について総務省、財務省でそれぞれ評価、検証しておられるというふうに思いますが、その結果について端的にお示しいただきたいと思います。', '121314370X00520240322');
const policyAnswer = {...speech(111, false, '今回の賃上げ促進税制の見直しに当たりましては、法人税のＥＢＰＭに関する勉強会を開催いたしまして、有識者の方々から助言をいただきまして、現行の税制の政策効果について、令和四年度の申告実績に基づきまして統計的、計量的な分析を行っております。', policyQuestion.issueID), speakerPosition:'財務省主税局長'};
const adjacentReply = {...speech(110, false, '税制改正要望の政策評価の内容を点検しております。', policyQuestion.issueID), speakerPosition:'総務省大臣官房審議官'};
const focusedCalls = [];
const recovered = await retrieveFastAssignments(focusedPlan, async (resource, params) => {
  focusedCalls.push([resource, params.any]);
  if (focusedCalls.length === 1) return { speechRecord: noisy };
  if (resource === 'speech') return { speechRecord: [policyAnswer] };
  return { meetingRecord: [{ issueID: policyQuestion.issueID, date:policyQuestion.date, speechRecord:[policyQuestion, adjacentReply, policyAnswer] }] };
}, undefined, { compactOnEmpty: true });
assert.deepEqual(focusedCalls, [['speech','賃上げ税制 EBPM'],['speech','賃上げ 税制 EBPM'],['meeting','賃上げ 税制 EBPM']]);
assert.equal(recovered.review_candidates[0].url, policyAnswer.speechURL);
assert.equal(recovered.review_candidates[0].question_url, policyQuestion.speechURL);
assert.equal(recovered.review_candidates[0].screening, 'unverified');
assert.deepEqual(recovered.shares, []);

const {makeRecallScorer,rankRecallQuestions}=await import('../worker/routing-core.mjs');
const memo=makeRecallScorer(plan);
const firstHit=memo(q.speech);
assert.ok(firstHit);
assert.equal(memo(q.speech),firstHit,'Exact repeated text shares scoring only within the same retrieval');
assert.notEqual(makeRecallScorer(plan)(q.speech),firstHit);
assert.equal(makeRecallScorer(makePlan('金融制度を改善するべきではないか'))(q.speech),null);
const unicodeAsk={...q,speech:q.speech.replace('。','。　\r\n')};
assert.deepEqual(rankRecallQuestions([unicodeAsk,a,other],plan,20,memo),
  rankRecallQuestions([unicodeAsk,a,other],plan,20));
assert.deepEqual(reviewCandidates(contiguousMeetings([unicodeAsk,a,other]),plan,96,memo),
  reviewCandidates(contiguousMeetings([unicodeAsk,a,other]),plan,96));
