import { routingVersion, makePlan } from './routing-core.mjs';
import { retrieveFastAssignments } from './fast-retrieval.mjs';
import { prepareSemanticPlan, reviewCompactAssignments, reviewSearchPairs, semanticConfiguration } from './semantic-review.mjs';
import { runCacheWrite } from './background-cache.mjs';
const frontendOrigin = "https://yagiharuka.github.io";
const publicRoutingVersion = routingVersion;
const analysisCacheSeconds = 86400;
const pendingAnalysisCacheSeconds = 300;
const rootPage = `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="robots" content="noindex"><title>国会会議録API中継</title><p>検索画面は <a href="https://yagiharuka.github.io/kokkai-ministry-router/">GitHub Pages</a> です。</p></html>`;
const departments = ["経済産業省", "厚生労働省", "文部科学省", "総務省", "財務省", "金融庁", "外務省", "法務省", "農林水産省", "国土交通省", "環境省", "防衛省", "デジタル庁", "こども家庭庁", "個人情報保護委員会"];
const lawTitles = new Map([
  ...departments.flatMap(name => ["設置法", "組織令", "組織規則"].map(suffix => [`${name}${suffix}`, name])),
  ["内閣府設置法", "内閣府・内閣官房等"],
  ["内閣府本府組織令", "内閣府・内閣官房等"],
  ["内閣府本府組織規則", "内閣府・内閣官房等"],
]);

function withCors(response) {
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", frontendOrigin);
  headers.set("Vary", "Origin");
  return new Response(response.body, { status: response.status, headers });
}

let requestQueue = Promise.resolve();
let lastNdlRequest = 0;

async function requestNdl(path, parameters, diagnostic = {}) {
  let release;
  const next = new Promise(resolve => { release = resolve; });
  const prior = requestQueue;
  requestQueue = next;
  const queued = Date.now();
  await prior;
  diagnostic.queue_wait_ms = Math.max(0, Date.now() - queued);
  try {
    const pause = Math.max(0, 3000 - (Date.now() - lastNdlRequest));
    const waiting = Date.now();
    if (pause) await new Promise(resolve => setTimeout(resolve, pause));
    diagnostic.throttle_wait_ms = Math.max(0, Date.now() - waiting);
    const source = new URL(`https://kokkai.ndl.go.jp/api/${path}`);
    for (const [key, value] of Object.entries(parameters)) source.searchParams.set(key, value);
    source.searchParams.set("recordPacking", "json");
    const fetching = Date.now();
    try {
      const response = await fetch(source, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(25000) });
      if (!response.ok) throw new Error(`国会会議録API HTTP ${response.status}`);
      const data = await response.json();
      if (data.error) throw new Error(`国会会議録API: ${data.error}`);
      return data;
    } finally { diagnostic.fetch_ms = Math.max(0, Date.now() - fetching); }
  } finally {
    lastNdlRequest = Date.now();
    release();
  }
}

// Cache public source responses only. Reuse never transfers another user's
// question, interpretation, or ministry judgment into this request.
const ndlCache = new Map(), ndlInFlight = new Map();
const ndlEdgeMaxBytes = 5 * 1024 * 1024;
const ndlMemoryMaxBytes = 2 * 1024 * 1024;
let ndlCacheBytes = 0;
async function fetchNdl(path, parameters, ctx = {}, diagnostic = {}) {
  const key = JSON.stringify([path, Object.entries(parameters).sort(([a], [b]) => a.localeCompare(b))]);
  const cached = ndlCache.get(key);
  if (cached && cached.until > Date.now()) { diagnostic.cache = 'memory'; return cached.data; }
  if (cached) { ndlCache.delete(key); ndlCacheBytes -= cached.bytes; }
  if (ndlInFlight.has(key)) { diagnostic.cache = 'in_flight'; return ndlInFlight.get(key); }
  let serializedChars;
  const pending = (async () => {
    // Cache API survives isolate restarts. Cache only public NDL source data,
    // with the complete search conditions as its key, not a topic label.
    const edge = typeof caches !== 'undefined' ? caches.default : null;
    const hash = edge ? [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))].map(b => b.toString(16).padStart(2, '0')).join('') : '';
    const edgeKey = hash ? `https://kokkai-ministry-router.haru620328.workers.dev/__source_cache/${hash}` : '';
    const cacheStarted = Date.now();
    try {
      const hit = edge && await edge.match(edgeKey);
      if (hit) { const data = await hit.json(); diagnostic.cache = 'edge'; return data; }
    } catch { /* Cache faults must not prevent source retrieval. */ }
    finally { diagnostic.cache_read_ms = Math.max(0, Date.now() - cacheStarted); }
    diagnostic.cache = 'miss';
    const data = await requestNdl(path, parameters, diagnostic);
    const json = JSON.stringify(data);
    serializedChars = json.length;
    // Enforce a wire-byte limit independently of the more conservative
    // per-entry memory limit. Most meeting text is multi-byte UTF-8.
    if (edge && serializedChars <= ndlEdgeMaxBytes) {
      const body = new TextEncoder().encode(json);
      if (body.byteLength <= ndlEdgeMaxBytes) {
        diagnostic.cache_write_deferred = await runCacheWrite(() => edge.put(edgeKey,
          new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8',
            'cache-control': 'public, max-age=3600' } })), ctx);
      }
    }
    return data;
  })();
  ndlInFlight.set(key, pending);
  try {
    const data = await pending, bytes = (serializedChars ?? JSON.stringify(data).length) * 2;
    if (bytes <= ndlMemoryMaxBytes) {
      while (ndlCache.size && (ndlCacheBytes + bytes > 12 * 1024 * 1024 || ndlCache.size >= 32)) {
        const oldest = ndlCache.keys().next().value;
        ndlCacheBytes -= ndlCache.get(oldest).bytes; ndlCache.delete(oldest);
      }
      ndlCache.set(key, { data, bytes, until: Date.now() + 3600000 });
      ndlCacheBytes += bytes;
    }
    return data;
  } finally { ndlInFlight.delete(key); }
}

async function routeCases(first, second, focus = "", question = "", env = {}, ctx = {}) {
  const started = Date.now(), hints = [first, second, focus].filter(Boolean);
  const sourceDiagnostics = [];
  const fetchSource = async (path, parameters) => {
    const sourceStarted = Date.now(), diagnostic = { resource: path };
    sourceDiagnostics.push(diagnostic);
    try { return await fetchNdl(path, parameters, ctx, diagnostic); }
    finally { diagnostic.total_ms = Math.max(0, Date.now() - sourceStarted); }
  };
  const fullQuestion = question || hints.join("の") + "について伺います。";
  const directPlan = makePlan(fullQuestion);
  if (!semanticConfiguration(env).ready) {
    const empty = { candidates: [], review_candidates: [], searched: [], searched_queries: [], errors: [], requests_used: 0, meetings_searched: 0, retrieved_meetings: [] };
    return { ...await reviewCompactAssignments(fullQuestion, empty, env, fetch, ctx), retrieval_rounds: 0 };
  }
  if (!directPlan.groups.length) throw new Error("質問案に具体的な対象や制度を含めてください。");
  let result = await retrieveFastAssignments(directPlan, fetchSource, undefined, { compactOnEmpty: true }), planStatus = 'direct', rounds = 1, planningMs = 0;
  if (result.errors.length && !result.searched.length) throw new Error(result.errors[0]);
  // Search does not wait for an AI plan. Use a semantic rewrite only when the
  // original wording could not produce any actual question/answer candidates.
  if (!result.review_candidates.length) {
    const planningStarted = Date.now();
    const prepared = await prepareSemanticPlan(fullQuestion, env, fetch, { searched_queries: result.searched_queries,
      result: '質問案の語では、対応づけられる質問と政府答弁の候補が見つからなかった' });
    planningMs = Math.max(0, Date.now() - planningStarted);
    planStatus = prepared.status;
    if (prepared.status === 'ready') {
      const more = await retrieveFastAssignments(prepared.plan, fetchSource, '2001-01-01');
      result = { ...more, searched: [...result.searched, ...more.searched],
        searched_queries: [...new Set([...result.searched_queries, ...more.searched_queries])],
        requests_used: result.requests_used + more.requests_used,
        selection_runs: result.selection_runs + more.selection_runs, selection_ms: result.selection_ms + more.selection_ms,
        errors: [...result.errors, ...more.errors], partial: result.partial || more.partial };
      rounds = 2;
    } else if (prepared.status === 'failed') {
      const timing = { retrieval_ms: Math.max(0, Date.now() - started), review_ms: 0,
        planning_ms: planningMs, total_ms: Math.max(0, Date.now() - started) };
      return { ...await reviewCompactAssignments(fullQuestion, result, env, fetch, ctx), assessment_status: 'failed',
        assessment_error: prepared.error_code, search_plan_status: planStatus, retrieval_rounds: rounds,
        source_diagnostics: sourceDiagnostics, timing, original_timing: { ...timing } };
    }
  }
  const retrieved = Date.now();
  // Preserve the execution context receiver for cache writes.
  const assessed = await reviewCompactAssignments(fullQuestion, result, env, fetch, {
    spreadReview: true, ...(typeof ctx.waitUntil === 'function' ? {waitUntil: ctx.waitUntil.bind(ctx)} : {}),
  });
  assessed.submitted_candidates = assessed.accepted_candidates + assessed.rejected_candidates +
    Math.max(0, assessed.uncertain_candidates - assessed.context_pending_candidates);
  const finished = Date.now();
  const timing = { retrieval_ms: Math.max(0, retrieved - started), review_ms: Math.max(0, finished - retrieved),
    planning_ms: planningMs, total_ms: Math.max(0, finished - started) };
  return { ...assessed, search_plan_status: planStatus, retrieval_rounds: rounds,
    analyzed_at: new Date(Date.now()).toISOString(),
    source_diagnostics: sourceDiagnostics, timing, original_timing: { ...timing } };
}

const routeCache = new Map(), routesInFlight = new Map();
let quotaBlockedUntil = 0;
const nextQuotaReset = () => (Math.floor(Date.now() / 86400000) + 1) * 86400000;
const quotaCacheKey = () => `https://kokkai-ministry-router.haru620328.workers.dev/__quota_state/${Math.floor(Date.now() / 86400000)}`;
async function knownQuotaPause(env) {
  const now = Date.now(), recorded = Date.parse(env.CLOUDFLARE_AI_QUOTA_PAUSED_UNTIL || '');
  // A recorded, observed limit expires automatically at the next UTC reset.
  if (recorded > now && recorded <= nextQuotaReset()) quotaBlockedUntil = Math.max(quotaBlockedUntil, recorded);
  if (quotaBlockedUntil > now) return quotaBlockedUntil;
  quotaBlockedUntil = 0;
  try {
    const hit = typeof caches !== 'undefined' && await caches.default.match(quotaCacheKey());
    if (hit) {
      const state = await hit.json();
      if (state.kind === 'daily_neuron_quota_v1' && typeof state.until === 'number' && state.until > now && state.until <= nextQuotaReset()) quotaBlockedUntil = state.until;
    }
  } catch { /* A cache fault cannot invent a quota state. */ }
  return quotaBlockedUntil;
}
async function recordQuotaPause(ctx) {
  quotaBlockedUntil = nextQuotaReset();
  if (typeof caches === 'undefined') return;
  await runCacheWrite(() => caches.default.put(quotaCacheKey(), Response.json({ until: quotaBlockedUntil, kind: 'daily_neuron_quota_v1' }, {
    headers: { 'cache-control': `public, max-age=${Math.max(1, Math.ceil((quotaBlockedUntil - Date.now()) / 1000))}` },
  })), ctx);
}
const searchInFlight = new Map();

async function readSearchBody(request, maxBytes) {
  const reader = request.body?.getReader();
  if (!reader) return { status: 400 };
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '', bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return { status: 413 };
      }
      text += decoder.decode(value, { stream: true });
    }
    return { text: text + decoder.decode() };
  } catch {
    return { status: 400 };
  } finally {
    reader.releaseLock();
  }
}

const validSearchQuestion = value => typeof value === 'string' && value.length >= 2 &&
  value.length <= 1200 && /[\p{L}\p{N}]/u.test(value);

function reviewPassages(excerpt, ranges) {
  if (!Array.isArray(ranges) || ranges.length < 1 || ranges.length > 8) return null;
  let previousEnd = 0;
  const passages = [];
  for (const range of ranges) {
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isInteger)) return null;
    const [start, end] = range;
    if (start < previousEnd || end <= start || end > excerpt.length) return null;
    const passage = excerpt.slice(start, end);
    if (!passage.trim() || passage.includes('[…省略…]')) return null;
    passages.push(passage);
    previousEnd = end;
  }
  return passages;
}

function parsePairReview(text) {
  let report;
  try { report = JSON.parse(text); } catch { return null; }
  const question = typeof report?.question === 'string' ? report.question.trim() : '';
  const candidates = report?.candidates;
  if (!validSearchQuestion(question) || !Array.isArray(candidates) || candidates.length < 1 || candidates.length > 24) return null;
  if (!candidates.every((row, index) => row?.id === String(index + 1) &&
    typeof row.question === 'string' && row.question.length > 0 && row.question.length <= 520 &&
    typeof row.answer === 'string' && row.answer.length > 0 && row.answer.length <= 580)) return null;
  return { question, candidates: candidates.map(row => {
    const question = reviewPassages(row.question, row.question_ranges);
    const answer = reviewPassages(row.answer, row.answer_ranges);
    return question && answer ? { id: row.id, question, answer } :
      { id: row.id, question: row.question, answer: row.answer };
  }) };
}

async function searchModelResponse(request, env, ctx, review = false) {
  const respond = (body, status = 200) => withCors(Response.json(body, {
    status, headers: { 'Cache-Control': 'no-store' },
  }));
  if (request.headers.get('Origin') !== frontendOrigin) return respond({ status: 'unavailable' }, 403);
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'text/plain')
    return respond({ status: 'invalid_question' }, 415);

  const body = await readSearchBody(request, review ? 90000 : 4800);
  if (body.status) return respond({ status: 'invalid_question' }, body.status);
  const input = review ? parsePairReview(body.text) : { question: body.text.normalize('NFKC').trim() };
  if (!input || !validSearchQuestion(input.question)) return respond({ status: 'invalid_question' }, 400);

  if (!semanticConfiguration(env).ready) return respond({ status: 'unavailable' }, 503);
  if (await knownQuotaPause(env)) return respond({ status: 'quota_exhausted' }, 429);

  const key = JSON.stringify(input);
  const pending = searchInFlight.get(key);
  if (pending) return (await pending).clone();
  if (searchInFlight.size >= 1) return respond({ status: 'busy' }, 429);

  const inference = (async () => {
    const result = review ? await reviewSearchPairs(input.question, input.candidates, env)
      : await prepareSemanticPlan(input.question, env, fetch, null, { singleAttempt: true });
    if (result.status === 'ready') return respond(review
      ? { status: 'ready', decisions: result.decisions, checked: result.checked,
        ...(result.pending ? { pending: result.pending } : {}), ...(result.evidence ? { evidence: result.evidence } : {}) }
      : { status: 'ready', queries: result.queries, subject: result.subject, context: result.context,
        ...(result.aliases?.length ? { aliases: result.aliases } : {}) });
    const error = result.error_code ?? result.status;
    if (error === 'quota_exhausted') {
      await recordQuotaPause(ctx);
      return respond({ status: 'quota_exhausted' }, 429);
    }
    return respond({
      status: error === 'model_busy' ? 'busy' : 'unavailable',
      ...(env.SEARCH_PLAN_DIAGNOSTICS === '1' && result.failureStage ? { failure: result.failureStage } : {}),
    }, 503);
  })();
  searchInFlight.set(key, inference);
  try {
    return (await inference).clone();
  } finally {
    searchInFlight.delete(key);
  }
}
async function cachedRoute(first, second, focus, question, env, ctx = {}) {
  const started = Date.now();
  const config = semanticConfiguration(env);
  const key = JSON.stringify([publicRoutingVersion, first, second, focus, question, config.ready, config.model]);
  const cacheHit = result => ({ ...result, analysis_cache_hit: true, review_model_calls: 0,
    original_timing: result.original_timing || (result.timing?.cached ? undefined : result.timing),
    source_diagnostics: [], selection_runs: 0, selection_ms: 0,
    review_cache_hits: (result.review_diagnostics || []).filter(d => d.completed === d.expected && !d.error).length,
    review_diagnostics: (result.review_diagnostics || []).map(({ usage, ...diagnostic }) => ({ ...diagnostic,
      cache_hit: diagnostic.completed === diagnostic.expected && !diagnostic.error, model_called: false,
      model_ms: 0, cache_read_ms: 0, total_ms: 0, cache_write_deferred: false })),
    timing: { total_ms: Date.now() - started, cached: true } });
  const cached = routeCache.get(key);
  if (cached && cached.until > Date.now()) return cacheHit(cached.result);
  if (routesInFlight.has(key)) return routesInFlight.get(key);
  // Exact-question results survive isolate restarts. Include the deployed
  // routing version and model configuration so old decisions cannot leak in.
  const edge = config.ready && typeof caches !== 'undefined' ? caches.default : null;
  let edgeKey = '';
  try {
    if (edge) {
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))].map(b => b.toString(16).padStart(2, '0')).join('');
      edgeKey = `https://kokkai-ministry-router.haru620328.workers.dev/__analysis_cache/${hash}`;
      const hit = await edge.match(edgeKey);
      if (hit) {
        const saved = await hit.json(), at = Date.parse(saved.analyzed_at || '');
        if (at <= Date.now() && at + analysisCacheSeconds * 1000 > Date.now()) return cacheHit(saved);
      }
    }
  } catch { /* Cache faults must not prevent a fresh review. */ }
  // Another request may have started while the asynchronous cache lookup ran.
  if (routesInFlight.has(key)) return routesInFlight.get(key);
  const refreshed = routeCache.get(key);
  if (refreshed && refreshed.until > Date.now()) return cacheHit(refreshed.result);
  const pausedUntil = config.ready && await knownQuotaPause(env);
  if (pausedUntil) return { shares: [], pairs: 0, evidence: [], candidates: [], review_candidates: [],
    searched: [], searched_queries: [], errors: [], requests_used: 0, meetings_searched: 0,
    assessment_status: 'failed', assessment_method: 'semantic', assessment_error: 'quota_exhausted',
    quota_reset_at: new Date(pausedUntil).toISOString(), routing_version: publicRoutingVersion,
    timing: { total_ms: Date.now() - started } };
  if (routesInFlight.has(key)) return routesInFlight.get(key);
  const afterQuotaCheck = routeCache.get(key);
  if (afterQuotaCheck && afterQuotaCheck.until > Date.now()) return cacheHit(afterQuotaCheck.result);
  if (routesInFlight.size >= 2) return null;
  const pending = routeCases(first, second, focus, question, env, ctx).then(result => ({ ...result, routing_version: publicRoutingVersion }));
  routesInFlight.set(key, pending);
  try {
    const result = await pending;
    if (result.assessment_error === 'quota_exhausted') {
      await recordQuotaPause(ctx);
      result.quota_reset_at = new Date(quotaBlockedUntil).toISOString();
    }
    if (routeCache.size >= 32) routeCache.delete(routeCache.keys().next().value);
    const now = Date.now();
    // A structurally correct uncertain decision is not an API failure, but
    // it can still leave the ministry split unresolved. Keep a short memo
    // for repeat clicks and let a later explicit search re-evaluate it.
    // Permanently withheld plenary excerpts alone do not need another AI call.
    const reviewablePending = (result.uncertain_candidates || 0) > (result.context_pending_candidates || 0);
    const reviewed = result.assessment_status === 'reviewed' && !result.assessment_partial && !result.partial;
    const complete = reviewed && !reviewablePending;
    const until = result.assessment_status === 'failed' ?
      (result.assessment_error === 'quota_exhausted' ? Math.min(now + 30000, quotaBlockedUntil) : now + 30000) :
      now + (complete ? analysisCacheSeconds * 1000 : reviewed && reviewablePending ? pendingAnalysisCacheSeconds * 1000 : 30000);
    routeCache.set(key, { result, until });
    if (edgeKey && complete) {
      await runCacheWrite(() => edge.put(edgeKey, Response.json(result,
        { headers: { 'cache-control': `public, max-age=${analysisCacheSeconds}` } })), ctx);
    }
    return result;
  } finally { routesInFlight.delete(key); }
}

export default {
  async fetch(request, env = {}, ctx = {}) {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/api/search-plan") {
      return searchModelResponse(request, env, ctx);
    }
    if (request.method === "POST" && url.pathname === "/api/search-pairs") {
      return searchModelResponse(request, env, ctx, true);
    }
    if (request.method === "GET" && url.pathname === "/api/status") {
      const ready = semanticConfiguration(env).ready, paused = ready && await knownQuotaPause(env);
      return withCors(Response.json({ routing_version: publicRoutingVersion, assessment_method: 'semantic',
        model_provider: 'cloudflare', model_ready: ready, can_analyze: Boolean(ready && !paused),
        search_plan_version: 13,
        ...(paused ? { assessment_error: 'quota_exhausted', quota_reset_at: new Date(paused).toISOString() } : {}),
        paid_fallback: false }, { headers: { 'cache-control': 'no-store' } }));
    }
    if (request.method === "GET" && url.pathname === "/") {
      return new Response(rootPage, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    if (request.method === "GET" && url.pathname === "/api/cases") {
      const question = (url.searchParams.get("question") || "").normalize("NFKC").trim();
      const first = (url.searchParams.get("first") || "").normalize("NFKC").trim();
      const second = (url.searchParams.get("second") || "").normalize("NFKC").trim();
      const focus = (url.searchParams.get("focus") || "").normalize("NFKC").trim();
      const valid = value => value.length >= 2 && value.length <= 30 && /^[\p{L}\p{N}々ー・]+$/u.test(value);
      if (question ? question.length < 8 || question.length > 1200 : !valid(first) || (second && (!valid(second) || first === second)) || (focus && !valid(focus))) {
        return withCors(Response.json({ error: "政策語を確認してください。" }, { status: 400 }));
      }
      try {
        const result = await cachedRoute(first, second, focus, question, env, ctx);
        if (!result) return withCors(Response.json({ error: "ほかの検索を処理中です。少し時間を置いて再試行してください。" }, { status: 429, headers: { 'Retry-After': '30' } }));
        return withCors(Response.json(result, { headers: { "cache-control": result.assessment_status === 'reviewed' && !result.assessment_partial && !result.partial ? "public, max-age=600" : "no-store" } }));
      } catch (error) {
        return withCors(Response.json({ error: error instanceof Error ? error.message : "会議録を取得できませんでした。" }, { status: 502 }));
      }
    }
    if (request.method === "GET" && url.pathname === "/api/jurisdiction") {
      const term = (url.searchParams.get("term") || "").trim();
      if (term.length < 2 || term.length > 30 || !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ー・]+$/u.test(term)) {
        return withCors(Response.json({ error: "照合語を確認してください。" }, { status: 400 }));
      }
      const source = new URL("https://laws.e-gov.go.jp/api/2/keyword");
      source.searchParams.set("keyword", term);
      source.searchParams.set("law_type", "Act,CabinetOrder,MinisterialOrdinance");
      source.searchParams.set("limit", "1000");
      try {
        const response = await fetch(source, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(25000) });
        if (!response.ok) throw new Error(`e-Gov法令API HTTP ${response.status}`);
        const data = await response.json();
        const matches = (data.items || []).flatMap(item => {
          const title = item.revision_info?.law_title || "";
          const ministry = lawTitles.get(title);
          if (!ministry) return [];
          const sentences = (item.sentences || []).map(sentence => String(sentence.text || "").replace(/<[^>]*>/g, "").trim());
          const snippet = (sentences.find(text => text.includes("に関すること")) || sentences[0] || "").slice(0,260);
          return [{ ministry, title, snippet, url: `https://laws.e-gov.go.jp/law/${item.law_info.law_id}` }];
        });
        return withCors(Response.json({ term, matches, truncated: Boolean(data.next_offset) }, { headers: { "cache-control": "public, max-age=600" } }));
      } catch (error) {
        return withCors(Response.json({ error: error instanceof Error ? error.message : "法令を取得できませんでした。" }, { status: 502 }));
      }
    }
    if (!["/api/meeting", "/api/speech"].includes(url.pathname) || request.method !== "GET") {
      return new Response("Not found", { status: 404 });
    }
    const term = (url.searchParams.get("any") || "").trim();
    const meetingName = (url.searchParams.get("nameOfMeeting") || "").trim();
    const from = url.searchParams.get("from") || "2020-01-01";
    const maximum = Number(url.searchParams.get("maximumRecords") || 5);
    const limit = url.pathname === "/api/speech" ? 30 : 10;
    if (term.length < 2 || term.length > 80 || meetingName.length > 30 ||
        (meetingName && !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々・]+$/u.test(meetingName)) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(from) ||
        !Number.isInteger(maximum) || maximum < 1 || maximum > limit) {
      return withCors(Response.json({ error: "検索条件を確認してください。" }, { status: 400 }));
    }
    const source = new URL(`https://kokkai.ndl.go.jp${url.pathname}`);
    source.searchParams.set("any", term);
    if (meetingName) source.searchParams.set("nameOfMeeting", meetingName);
    source.searchParams.set("from", from);
    source.searchParams.set("maximumRecords", String(maximum));
    source.searchParams.set("recordPacking", "json");
    try {
      const result = await fetch(source, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(25000) });
      if (!result.ok) throw new Error(`国会会議録API HTTP ${result.status}`);
      const body = await result.text();
      JSON.parse(body);
      return withCors(new Response(body, {
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=600" },
      }));
    } catch (error) {
      return withCors(Response.json({ error: error instanceof Error ? error.message : "会議録を取得できませんでした。" }, { status: 502 }));
    }
  },
};

