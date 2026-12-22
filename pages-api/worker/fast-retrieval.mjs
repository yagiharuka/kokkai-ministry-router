import { normalize, facetQuery, makeRecallScorer, rankRecallQuestions, reviewCandidates, routingVersion, needsFullPlenaryContext } from './routing-core.mjs';

// Reuse complete speeches only within uninterrupted runs. A missing speech
// might be a new question; never attach a later reply across that gap.
export function contiguousMeetings(speeches) {
  const groups = new Map(), runs = [];
  for (const speech of speeches) {
    if (!speech.issueID || !speech.speechID || speech.speechOrder == null || speech.speechOrder === '' || !Number.isInteger(Number(speech.speechOrder))) continue;
    if (!groups.has(speech.issueID)) groups.set(speech.issueID, new Map());
    groups.get(speech.issueID).set(speech.speechID, speech);
  }
  for (const [issueID, group] of groups) {
    let run, previous = -2;
    for (const speech of [...group.values()].sort((a, b) => Number(a.speechOrder) - Number(b.speechOrder))) {
      const order = Number(speech.speechOrder);
      if (order !== previous + 1) {
        run = { issueID, date: speech.date || '', nameOfMeeting: speech.nameOfMeeting || '', speechRecord: [] };
        runs.push(run);
      }
      run.speechRecord.push(speech); previous = order;
    }
  }
  return runs;
}

// For an all-empty literal search on several long concepts, relax the
// transport query, not the relevance rubric. Keep the actor, the object,
// and the final qualifier in the same search; do not fall back to actor only.
const genericObjectTail = /^(?:設備|設置|導入|事業|事例|施設|計画|制度|利用|活用)$/u;
function compactContextQuery(plan) {
  const [actor, object, qualifier] = plan.groups.filter(g => g.role !== 'requested_change');
  if (!actor || !object || !qualifier || actor.parts.length < 2 || object.parts.length < 4 ||
      !object.parts.slice(-2).every(term => genericObjectTail.test(term))) return '';
  const terms = [actor.parts[0], object.parts.at(-3), qualifier.text];
  return new Set(terms).size === 3 && terms.every(term => term?.length >= 2) ? terms.join(' ') : '';
}

export async function retrieveFastAssignments(plan, fetchNdl, since = '2001-01-01', options = {}) {
  const year = new Date().getUTCFullYear(), recentSince = `${year - 2}-01-01`;
  const requestLimit = Math.max(0, Math.min(3, options.maxRequests ?? 3));
  const excluded = new Set(options.excludeMeetings || []);
  const scoreRecall = makeRecallScorer(plan);
  const pool = new Map(), full = new Map(), searched = [], searchedQueries = [], errors = [];
  let literalIssue, requests = 0, searchLimited = false, hitCount = 0, emptyLiteralResults = 0;
  const focusedQuery = options.compactOnEmpty && !compactContextQuery(plan) ? facetQuery(plan) : '';
  const preserveFacets = Boolean(focusedQuery);
  const queryTerms = preserveFacets
    ? [...new Set([plan.groups.filter(group => group.role !== 'requested_change').map(group => group.text).join(' '), focusedQuery])]
    : [...new Set(plan.queries)].slice(0, 2);
  const records = () => [...contiguousMeetings([...pool.values()]).filter(m => !full.has(m.issueID)), ...full.values()];
  let sourceRevision = 0, sampledRevision = -1, sampledRows;
  let selectionRuns = 0, selectionMs = 0;
  const sample = () => {
    if (sampledRevision !== sourceRevision) {
      const started = Date.now();
      sampledRows = reviewCandidates(records(), plan, 96, scoreRecall, { prioritizeFocus: preserveFacets });
      sampledRevision = sourceRevision; selectionRuns++;
      selectionMs += Math.max(0, Date.now() - started);
    }
    return sampledRows;
  };
  const sufficient = rows => {
    const stronger = rows.filter(row => (preserveFacets ? row.focus_evidence : row.retrieval_score >= .75) && !needsFullPlenaryContext(row));
    return new Set(stronger.map(row => row.case_id)).size >= 12 &&
      new Set(stronger.map(row => row.case_id.split(':')[0])).size >= 3;
  };
  // The first request already includes full speech bodies from many meetings.
  // Keep rare/older named programmes eligible; the API returns newest first.
  for (const query of queryTerms) {
    if (requests >= requestLimit) break;
    try {
      requests++;
      const data = await fetchNdl('speech', { any: query, from: since, until: `${year}-12-31`, maximumRecords: '100' });
      searched.push(`${query}（${since.slice(0, 4)}–${year}）`); searchedQueries.push(query);
      hitCount += Number(data.numberOfRecords || data.speechRecord?.length || 0);
      if (data.numberOfRecords === 0 && !(data.speechRecord?.length || 0)) emptyLiteralResults++;
      searchLimited ||= Boolean(data.nextRecordPosition);
      const sourceRows = (data.speechRecord || []).filter(speech => !excluded.has(speech.issueID));
      for (const speech of sourceRows) pool.set(speech.speechID, speech);
      if (sourceRows.length) sourceRevision++;
      if (sufficient(sample())) break;
      // Spend the remaining requests on alternate wording and its complete
      // meetings, instead of filling the review pool from an actor-only query.
      if (preserveFacets && query !== focusedQuery) continue;
      // A few non-empty hits do not establish an adequate sample. Restore
      // missing turns first, then try the concise alternative if still thin.
      if ((sourceRows.length || preserveFacets) && requests < requestLimit) {
        const ranked = preserveFacets ? [] : rankRecallQuestions(sourceRows, plan, 20, scoreRecall);
        const byId = new Map(sourceRows.map(s => [s.issueID, s]));
        const committees = [...new Set(ranked.map(([id]) => byId.get(id)?.nameOfMeeting).filter(name => name && name !== '本会議'))].slice(0, 3);
        const dates = sourceRows.map(s => s.date).filter(Boolean).sort();
        const from = dates[0] && dates[0] > since ? dates[0] : since;
        try {
          requests++;
          // The last literal hit can be about a product only. If the first
          // search was empty, retain actor + compound core + stated qualifier
          // in the final meeting search, without inheriting a single hit's date.
          const subject = plan.groups.filter(g => g.role !== 'requested_change');
          const [actor, object, qualifier] = subject;
          const focused = options.compactOnEmpty && !plan.recall_groups &&
            !errors.length && !searchLimited && emptyLiteralResults === 1 &&
            requests === 3 && subject.length === 3 && sourceRows.length === 1 &&
            object.parts.length >= 3 && genericObjectTail.test(object.parts.at(-1)) &&
            query === object.text && !normalize(sourceRows[0].speech).includes(qualifier.text)
              ? [actor.text, object.parts.slice(-2).join(''), qualifier.text].join(' ') : '';
          if (focused) {
            literalIssue = sourceRows[0].issueID;
            searchedQueries.push(focused);
            searched.push(focused + '（会議・条件を保持）');
          }
          if (preserveFacets) searched.push(query + '（会議・条件を保持）');
          const expanded = await fetchNdl('meeting', { any: focused || query, from: focused || preserveFacets ? since : from, until: `${year}-12-31`, maximumRecords: '10',
            ...(!focused && !preserveFacets && committees.length ? { nameOfMeeting: committees.join(' ') } : {}) });
          searchLimited ||= Boolean(expanded.nextRecordPosition);
          for (const meeting of expanded.meetingRecord || []) if (!excluded.has(meeting.issueID)) {
            full.set(meeting.issueID, meeting); sourceRevision++;
          }
        } catch (error) { errors.push(error instanceof Error ? error.message : '会議録APIを取得できませんでした。'); }
        if (sufficient(sample())) break;
      }
    } catch (error) { errors.push(error instanceof Error ? error.message : '会議録APIを取得できませんでした。'); }
  }
  // A broad speech hit is not a complete question/answer pair. The
  // meeting endpoint supplies the surrounding exchange in one bounded call.
  if (options.compactOnEmpty && !errors.length && emptyLiteralResults === 2 && !searchLimited &&
      searchedQueries.length === 2 && requests < requestLimit) {
    const query = compactContextQuery(plan);
    if (query && !queryTerms.includes(query)) {
      try {
        requests++;
        const expanded = await fetchNdl('meeting', { any: query, from: since, until: `${year}-12-31`, maximumRecords: '10' });
        searched.push(`${query}（${since.slice(0, 4)}–${year}）`); searchedQueries.push(query);
        searchLimited ||= Boolean(expanded.nextRecordPosition);
        for (const meeting of expanded.meetingRecord || []) if (!excluded.has(meeting.issueID)) {
          full.set(meeting.issueID, meeting); sourceRevision++;
        }
      } catch (error) { errors.push(error instanceof Error ? error.message : '会議録APIを取得できませんでした。'); }
    }
  }
  const review = sample();
  searchLimited ||= requests >= requestLimit && !sufficient(review) && queryTerms.length > searchedQueries.length;
  const meetingIds = [...new Set(records().map(m => m.issueID))];
  // Counterfactual budget only where we have the original meeting in hand.
  // Count the original distinct, reviewable seats before admitting new sources.
  const baseline = new Set(review.filter(row => !row.ministry_pending &&
    !needsFullPlenaryContext(row) && (!literalIssue || row.case_id.startsWith(literalIssue + ':')))
    .map(row => JSON.stringify([row.case_id, row.ministry])));
  const comparable = (!literalIssue || full.has(literalIssue)) && review.length < 96;
  const seatBudget = comparable && baseline.size ? Math.min(24, baseline.size) : 24;
  return { shares: [], pairs: 0, evidence: [], candidates: [], review_candidates: review,
    seat_budget: seatBudget,
    searched, searched_queries: searchedQueries, requests_used: requests,
    selection_runs: selectionRuns, selection_ms: selectionMs,
    retrieved_meetings: [...full.keys()], meetings_searched: meetingIds.length,
    full_meetings: full.size, speech_hits: hitCount, retrieved_candidates: review.length,
    retrieved_cases: new Set(review.map(row => row.case_id)).size,
    errors, partial: errors.length > 0,
    historical_only: review.length > 0 && review.every(r => r.date && r.date < recentSince),
    recent_since: recentSince, search_limited: searchLimited,
    routing_version: routingVersion, retrieval_strategy: 'progressive_speech_and_context',
    query_concepts: plan.groups.map(g => g.text) };
}

