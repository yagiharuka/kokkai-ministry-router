const $=id=>document.getElementById(id);
const stop=new Set(["について","として","ため","政府","どのよう","どう","こと","もの","これ","それ","何","どこ","また","さらに","及び","並びに","より","から","ある","する","いる","れる","政策","対応","質問","現在","今後","我が国","日本","促進","推進","進める","検討","べき","では","ない","すべ","強化","必要","見直し"]);
const segmenter=new Intl.Segmenter("ja",{granularity:"word"});
function policyPhrases(input){
 const chunks=[];let run=[],pending="";
 const flush=()=>{if(run.length)chunks.push(run.join(""));run=[];pending=""};
 for(const part of segmenter.segment(input.normalize("NFKC"))){
  const word=part.segment.trim();
  if(word==="ー"&&run.length){run.push(word);continue}
  if(part.isWordLike&&word.length===1&&/^\p{Script=Han}$/u.test(word)){
   if(word==="界"){flush();continue}
   if(run.length)run.push(word);else pending=word;
   continue;
  }
  if(!part.isWordLike||word.length<2||stop.has(word)||/^[0-9０-９]+$/.test(word)){flush();continue}
  run.push(pending+word);pending="";
 }
 flush();
 return [...new Set(chunks.filter(x=>x.length>=2))].slice(0,3);
}
function escape(s){return String(s||"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
const api="https://kokkai-ministry-router.haru620328.workers.dev/api/";
async function getJson(url,timeout=70000,options={}){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeout);
 try{const response=await fetch(url,{...options,signal:controller.signal});if(!response.ok){const detail=await response.json().catch(()=>({}));throw new Error(detail.error||"検索APIが応答しませんでした。")}return await response.json()}
 finally{clearTimeout(timer)}
}
function lawSearchTerm(primary){
 const parts=[...segmenter.segment(primary)].filter(x=>x.isWordLike&&x.segment.length>=3&&!stop.has(x.segment)).map(x=>x.segment);
 return /^[ァ-ヶー・]+$/.test(primary)?primary:(parts[0]||primary);
}
async function analyze(input){
 const started=Date.now();
 const phrases=policyPhrases(input);
 const lawTerm=phrases.length?lawSearchTerm(phrases[0]):'';
 const lawRequest=lawTerm?getJson(api+"jurisdiction?"+new URLSearchParams({term:lawTerm})).catch(()=>({matches:[],error:true})):Promise.resolve({matches:[]});
 const params={question:input,v:"20261222-94"};
 // Let the server's analysis cache report current wait and original timings.
 const cases=await getJson(api+"cases?"+new URLSearchParams(params),115000,{cache:'no-store'});
 // Supplementary laws must not delay the actual ministry result.
 return {...cases,elapsedSeconds:Math.round((Date.now()-started)/1000),question:input,unit:"質疑",laws:[],lawTerm,lawTask:lawRequest,lawSkipped:!cases.shares.length};
}
function evidenceCard(x){
 const q=x.question_evidence||x.question,a=x.answer_evidence||x.answer;
 const full=q!==x.question||a!==x.answer?'<details><summary>質疑の前後を読む</summary><p><b>質問</b>'+escape(x.question)+'</p><p><b>答弁</b>'+escape(x.answer)+'</p></details>':'';
 return '<article><div class="meta"><strong>'+escape(x.ministry)+'</strong><span>'+escape(x.date)+' · '+escape(x.meeting)+'</span></div><p><b>質問</b>'+escape(q)+'</p><p><b>答弁</b>'+escape(a)+'</p>'+(x.review_reason?'<p><b>理由</b>'+escape(x.review_reason)+'</p>':'')+full+'<footer><span>'+escape(x.speaker)+'（'+escape(x.position)+'）</span>'+(/^https:\/\/kokkai\.ndl\.go\.jp\//.test(x.url||'')?'<a href="'+escape(x.url)+'" target="_blank" rel="noopener noreferrer">会議録の発言を見る ↗</a>':'')+'</footer></article>';
}

function lawSection(r){
 const laws=r.assessment_status==='reviewed'&&r.shares?.length?r.laws||[]:[];
 return laws.length?'<div class="examples"><h3>法令上の所掌（e-Gov法令検索）</h3><p class="caveat">政策語「'+escape(r.lawTerm)+'」を含む設置法・組織令・組織規則の条文です。個別事業の担当を確定する根拠ではありません。</p>'+laws.map(x=>'<article><div class="meta"><strong>'+escape(x.ministry)+'</strong><span>'+escape(x.title)+'</span></div><p>'+escape(x.snippet)+'</p><footer><a href="'+escape(x.url)+'" target="_blank" rel="noopener noreferrer">e-Govの法令を見る ↗</a></footer></article>').join('')+'</div>':'';
}
function validDuration(value){return typeof value==='number'&&Number.isFinite(value)&&value>=0}
function timingObject(value){return value&&typeof value==='object'&&!Array.isArray(value)?value:null}
function cachedResult(r){return r.analysis_cache_hit===true||timingObject(r.timing)?.cached===true}
function timingDetails(value){
 const timing=timingObject(value);
 if(!timing||timing.cached===true)return '';
 return [['retrieval_ms','会議録検索'],['review_ms','AI判定'],['total_ms','合計']].filter(([key])=>validDuration(timing[key])).map(([key,label])=>label+' '+formatMilliseconds(timing[key])).join(' · ');
}
function formatMilliseconds(value){return value>0&&value<100?'0.1秒未満':(value/1000).toFixed(1)+'秒'}
function timingSection(r){
 const row=(kind,text)=>'<p class="caveat" data-stage-timing="'+kind+'">'+escape(text)+'</p>';
 if(!cachedResult(r)){
  const details=timingDetails(r.timing);
  return details?row('current','処理時間：'+details):'';
 }
 const timing=timingObject(r.timing);
 const current=validDuration(r.elapsedSeconds)?'今回の表示待ち：'+r.elapsedSeconds+'秒':validDuration(timing?.total_ms)?'今回の処理時間：'+formatMilliseconds(timing.total_ms):'';
 const original=timingDetails(r.original_timing);
 return (current?row('current',current+'（保存済みの結果）'):'')+(original?row('original','元の分析時間：'+original):'');
}
function diagnosticRows(value){
 // Explicitly allow only numeric metrics, boolean states and known error codes.
 // Never copy source text, questions, provider responses or arbitrary properties.
 const errors=new Set(['invalid_review','invalid_model_output','model_incomplete','model_output_limit','quota_exhausted','model_busy','model_request_failed','model_input_limit','model_timeout','model_access_denied','invalid_json']);
 return (Array.isArray(value)?value:[]).slice(0,7).map(item=>{
  const source=timingObject(item)||{},row={};
  for(const key of ['expected','completed','input_chars','output_token_limit','model_ms','cache_read_ms','total_ms','started_after_ms','returned','unknown_id','invalid_shape','invalid_fields','duplicate_id','omitted_unused_refs']){
   if(Number.isSafeInteger(source[key])&&source[key]>=0)row[key]=source[key];
  }
  for(const key of ['cache_hit','model_called'])if(typeof source[key]==='boolean')row[key]=source[key];
  const usage=timingObject(source.usage);
  for(const key of ['input_tokens','output_tokens'])if(Number.isSafeInteger(usage?.[key])&&usage[key]>=0)row[key]=usage[key];
  if(errors.has(source.error))row.error=source.error;
  if(['compact_json_v3','scope_json_v3','proposal_v1','proposal_scope_v1'].includes(source.output_format))row.output_format=source.output_format;
  const failures=timingObject(source.validation_failures);
  for(const key of ['missing_semantic_fields','missing_accepted_refs','unknown_fields','non_string_fields','invalid_row','blank_comparison','long_comparison','invalid_decision','invalid_relation','blank_accepted_roles_or_refs','unknown_accepted_refs']){
   if(Number.isSafeInteger(failures?.[key])&&failures[key]>=0)(row.validation_failures||={})[key]=failures[key];
  }
  const relations=timingObject(source.invalid_relation_details);
  for(const key of ['blank','surrounding_whitespace','letter_case','decision_code','other']){
   if(Number.isSafeInteger(relations?.[key])&&relations[key]>=0)(row.invalid_relation_details||={})[key]=relations[key];
  }
  return row;
 });
}
function diagnosticText(r,rows){
 if(!rows.length)return '';
 const metric=(value,unit='')=>Number.isSafeInteger(value)&&value>=0?value+unit:'未提供';
 const cached=cachedResult(r),lines=['処理時間の診断', '結果：'+(cached?'保存済みの結果を表示':'今回の分析')];
 if(/^\d{8}-\d{1,3}$/.test(r.routing_version||''))lines.push('公開版：'+r.routing_version);
 if(typeof r.analyzed_at==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(r.analyzed_at)&&Number.isFinite(Date.parse(r.analyzed_at)))lines.push('元の分析日時：'+r.analyzed_at);
 const overall=timingObject(cached?r.original_timing:r.timing);
 if(overall&&!overall.cached){
  const stages=[['retrieval_ms','会議録検索'],['planning_ms','検索語の追加検討（検索時間の内数）'],['review_ms','AI判定'],['total_ms','全体']];
  for(const [key,label] of stages)if(Number.isSafeInteger(overall[key])&&overall[key]>=0)lines.push((cached?'元の分析の':'今回の')+label+'：'+overall[key]+'ms');
 }
 lines.push('※候補判定は並列です。必要な追加確認は、判定済みの候補から並行して始まることがあります。時間の合計と全体の待ち時間は異なります。');
 const failureLabels={missing_semantic_fields:'意味項目の欠落',missing_accepted_refs:'採用根拠欄の欠落',unknown_fields:'未定義の項目',non_string_fields:'文字列以外の値',invalid_row:'判定行の形式不正',blank_comparison:'理由が空欄',long_comparison:'理由の長さ超過',invalid_decision:'採否の値が不正',invalid_relation:'対象分類の値が不正',blank_accepted_roles_or_refs:'採用時の対象・活動・根拠が空欄',unknown_accepted_refs:'原文に存在しない採用根拠番号'};
 rows.forEach((row,i)=>{
  const reused=cached||row.cache_hit===true;
  const state=cached?'保存した診断を表示（今回はAI未実行）':row.cache_hit===true?'保存した判定を再利用':row.model_called===true?'今回AIを実行':row.model_called===false?'AIは未実行':'実行状態は未提供';
  lines.push('', 'バッチ '+(i+1)+'：'+state,
   '候補：'+metric(row.expected,'件')+' / 完了：'+metric(row.completed,'件'),
   '入力サイズ：'+metric(row.input_chars,'文字'),
   '入力トークン：'+(reused?'今回はAI未実行のため未提供':metric(row.input_tokens)),
   '出力トークン：'+(reused?'今回はAI未実行のため未提供':metric(row.output_tokens)),
   '生成上限：'+metric(row.output_token_limit,'トークン')+'（実消費量ではありません）',
   'AI待ち時間：'+(reused?'今回は未実行。元の時間は取得できません。':metric(row.model_ms,'ms')));
  if(!cached)lines.push('キャッシュ読出：'+metric(row.cache_read_ms,'ms')+' / バッチ全体：'+metric(row.total_ms,'ms'));
  if(row.output_format)lines.push('判定段階：'+(row.output_format==='proposal_v1'?'提案への応答':row.output_format==='proposal_scope_v1'?'提案の対象を追加確認':row.output_format==='scope_json_v3'?'対象の追加確認':'初回判定'));
  if(!cached&&Number.isSafeInteger(row.started_after_ms))lines.push('AI判定段階の開始から：'+metric(row.started_after_ms,'ms')+'後に開始');
  for(const [key,label] of [['returned','返却された判定行'],['unknown_id','未知の候補ID'],['duplicate_id','重複した候補ID'],['invalid_shape','行形式の不正'],['invalid_fields','項目・根拠の不正'],['omitted_unused_refs','未使用の引用欄を補完']]){
   if(Number.isSafeInteger(row[key]))lines.push(label+'：'+metric(row[key],'件'));
  }
  for(const [key,label] of Object.entries(failureLabels))if(Number.isSafeInteger(row.validation_failures?.[key]))lines.push('検証内訳・'+label+'：'+metric(row.validation_failures[key],'件'));
  const relationLabels={blank:'空欄・空白のみ',surrounding_whitespace:'既知の分類名の前後に空白',letter_case:'既知の分類名の大文字小文字違い（前後空白を含む）',decision_code:'対象分類欄に採否コード',other:'その他の未定義値（原文非記録）'};
  for(const [key,label] of Object.entries(relationLabels))if(Number.isSafeInteger(row.invalid_relation_details?.[key]))lines.push('分類不正の内訳・'+label+'：'+metric(row.invalid_relation_details[key],'件'));
  if(row.error)lines.push('エラー分類：'+row.error);
 });
 return lines.join('\n');
}
function diagnosticSection(text){
 return text?'<details class="diagnostics"><summary>詳しい処理時間</summary><p class="caveat">質問・答弁本文を含まない診断です。表示やコピーで追加のAI判定は行いません。</p><label for="diagnostic-text">診断データ</label><textarea id="diagnostic-text" readonly rows="12" spellcheck="false">'+escape(text)+'</textarea><div class="actions"><button type="button" id="diagnostic-copy">診断をコピー</button><span id="diagnostic-copy-status" role="status" aria-live="polite"></span></div></details>':'';
}
function bindDiagnosticCopy(text){
 if(!text)return;
 const button=$('diagnostic-copy'),field=$('diagnostic-text'),status=$('diagnostic-copy-status');
 button.addEventListener('click',async()=>{
  if(button.disabled)return;
  button.disabled=true;status.textContent='';
  try{
   if(typeof globalThis.navigator?.clipboard?.writeText!=='function')throw new Error('clipboard_unavailable');
   await globalThis.navigator.clipboard.writeText(text);
   if($('diagnostic-copy')===button)status.textContent='コピーしました';
  }catch{
   if($('diagnostic-copy')!==button)return;
   status.textContent='上の診断データを長押ししてコピーしてください。';
   field.focus();field.select();field.setSelectionRange(0,field.value.length);
  }finally{if($('diagnostic-copy')===button)button.disabled=false;}
 });
}
// Independent full-text results. Never infer an assignment, repair AI citations,
// or promote a model decision. Only show literal sentences from one record.
function sourceMatches(input,rows){
 const query=String(input||'').normalize('NFKC').trim();
 const split=query.match(/^([\p{L}\p{N}・ー]{4,60}?)(?:を|は|について)(.+)$/u);
 if(!split)return [];
 const actions=[/やめ|止める|廃止|撤廃|打ち切|中止|廃する/u,/見直|再検討|禁止|規制|廃止|撤廃/u,/禁止|禁じ/u,/継続|存続|維持/u,/縮小|削減|縮減/u,/拡大|増額|増や|拡充/u];
 const action=actions.find(re=>re.test(split[2]));
 const terms=split[1].replace(/の(?:あり方|在り方|是非)$/u,'').split('の');
 if(terms.some(t=>t.length<2)||terms.length>4||(!action&&terms.length<2))return [];
 const focus=terms.at(-1), subject=terms[0];
 const hits=[],seen=new Set();
 const tokens=new Map(terms.map(term=>[term,[...segmenter.segment(term)].filter(part=>part.isWordLike).map(part=>part.segment)]));
 const contains=(text,term)=>{
  const value=text.normalize('NFKC');
  const parts=tokens.get(term);
  return value.includes(term)||Boolean(parts?.length>1&&parts.every(part=>value.includes(part)));
 };
 const sentences=t=>t.match(/[^。！？?]+[。！？?]?/gu)||[];
 for(const row of rows){
  if(!row?.position||typeof row.question!=='string'||typeof row.answer!=='string'||row.meeting==='本会議'||seen.has(row.url)||
     !/^https:\/\/kokkai\.ndl\.go\.jp\/txt\/[A-Za-z0-9]+\/\d+$/.test(row.url))continue;
  const qs=sentences(row.question),as=sentences(row.answer);
  const both=t=>contains(row.question,t)&&contains(row.answer,t);
  if(!both(subject)||!contains(row.answer,focus))continue;
  // Require every modifier in the pair. An acronym may be spelled out in
  // the source, so retain a long, literal noun following it on both sides.
  if(!terms.slice(1,-1).every(t=>both(t)||(/^[A-Z]{2,}[一-龥]{4,}$/u.test(t)&&both(t.replace(/^[A-Z]+/,'')))))continue;
  const anchor=focus.length>=6?focus.slice(0,-2):focus;
  const q=action?qs.find(s=>s.includes(anchor)&&action.test(s)):
    qs.find(s=>contains(s,subject)&&contains(s,focus))||qs.findLast(s=>contains(s,subject));
  const a=as.find(s=>contains(s,focus)&&(action?action.test(s)||/見直|検討|維持|方針|慎重|必要性/u.test(s):contains(s,subject)));
  if(!q||!a)continue;
  seen.add(row.url);
  hits.push({...row,question_evidence:q,answer_evidence:a,review_reason:'',
   ministry:row.position});
 }
 return hits.sort((a,b)=>Number(a.candidate_id?.slice(1)||0)-Number(b.candidate_id?.slice(1)||0)).slice(0,3);
}
function sourceMatchSection(items){
 if(!items.length)return '';
 return '<div class="examples"><h3>質問と答弁の原文に共通する語がある質疑</h3><p class="caveat">答弁当時の肩書きを表示しています。原文の語句で抽出した候補で、所管は未確定です。AIの採用件数や割合には含めていません。</p>'+items.map(evidenceCard).join('')+'</div>';
}
function decisionSourceSection(items){
 if(!items.length)return '';
 const list=items.map(x=>'<article><div class="meta"><strong>'+escape(x.position)+'</strong><span>'+escape(x.date)+' · '+escape(x.meeting)+'</span></div><p>'+escape(x.sentence)+'</p><footer><span>'+escape(x.speaker)+'</span><a href="'+escape(x.url)+'" target="_blank" rel="noopener noreferrer">会議録の発言を見る ↗</a></footer></article>').join('');
 return '<div class="examples"><h3>参考　「'+escape(items[0].topic)+'」に言及した答弁</h3><p class="caveat">AIが今回の問いへの直接の答弁として採用しなかった発言です。答弁者の肩書きと原文を確認できます。割合には含めていません。</p>'+list+'</div>';
}
function render(r){
 const reviewed=r.assessment_status==='reviewed';
 const shares=reviewed?r.shares||[]:[];
 const evidence=shares.length?r.evidence||[]:[];
 const pending=r.review_candidates||[];
 const attribution=reviewed&&Array.isArray(r.attribution_pending)?r.attribution_pending.slice(0,24):[];
 const matches=(reviewed||r.assessment_status==='failed')&&!shares.length&&!attribution.length?sourceMatches(r.question,[...pending,...(r.rejected_evidence||[])]):[];
 const related=reviewed&&!shares.length&&Array.isArray(r.decision_sources)?r.decision_sources.filter(x=>x&&!matches.some(m=>m.url===x.url)&&typeof x.sentence==='string'&&typeof x.topic==='string'&&x.sentence.includes(x.topic)&&/^https:\/\/kokkai\.ndl\.go\.jp\/txt\/[A-Za-z0-9]+\/\d+$/.test(x.url)).slice(0,3):[];
 let title='関連質疑での答弁割合',note='',count='';
 if(shares.length){
  count=r.pairs+'件の質疑から算出';
  note='割合は、質問案と同じ政策課題への答弁として採用した質疑の省庁別内訳です。一質疑に複数省庁が答えた場合は均等に分けます。正式な所管や、将来の答弁担当になる確率ではありません。少数事例では参考値として扱ってください。';
  if(r.historical_only)note+='今回採用したのは '+escape(r.recent_since)+' より前の過去事例のみです。現在の担当を示すものとして扱わないでください。';
 }else if(r.assessment_status==='external_review'||r.assessment_status==='not_configured'||!r.assessment_status){
  title='自動判定の接続を準備しています';
  note='サイト側のAI判定がまだ接続されていません。国会図書館の会議録APIの残高不足ではありません。利用する方の支払いや設定は不要です。';
  count=pending.length?'未判定の候補 '+pending.length+'件':'';
 }else if(r.assessment_status==='failed'){
  title=r.assessment_error==='quota_exhausted'?'AI判定の本日の無料枠を使い切りました':r.assessment_error==='model_busy'?'AI判定が混み合っています':'文脈判定を完了できませんでした';
  note=r.assessment_error==='quota_exhausted'?'国会図書館のAPIではなく、AI判定サービスの無料枠による停止です。アプリは日本時間の午前9時以降に受付を再確認できますが、提供元の利用枠が回復する時刻は保証できません。有料サービスへ自動で切り替えることはありません。':'AIによる関連性の確認が完了していません。少し時間を置いて再試行してください。';
  count=pending.length?'未判定の候補 '+pending.length+'件':'';
 }else if(reviewed){
  title=attribution.length?'関連する答弁あり・担当区分は未確定':'採用できる答弁を確認できませんでした';
  note=attribution.length?'関連性は確認できましたが、兼務する答弁者がどの立場で答えたかは確認できませんでした。':pending.length?'関連性を判断するには文脈が不足する候補が残っています。今回の結果だけで担当省庁を確定できません。':'取得した候補から、質問案と同じ政策課題への答弁を確認できませんでした。質問を言い換えて再検索すると、別の候補が見つかる場合があります。';
  count=r.reviewed_candidates+'件の候補を確認';
 }else{
  title='今回の検索では候補を確認できませんでした';
  note='検索範囲と取得件数に上限があります。関連する会議録が存在しないことを示す結果ではありません。質問を言い換えて再検索してください。';
 }
 const submitted=Number(r.submitted_candidates??(Number(r.reviewed_candidates||0)+Math.max(0,Number(r.uncertain_candidates||0)-Number(r.context_pending_candidates||0))));
 const incomplete=Math.max(0,submitted-Number(r.reviewed_candidates||0));
 const held=Math.max(0,Number(r.uncertain_candidates||0)-incomplete-Number(r.context_pending_candidates||0));
 const stats=typeof r.submitted_candidates==='number'?'<p class="caveat">検索で抽出 '+Number(r.retrieved_candidates||0)+'件 · 判定完了 '+Number(r.reviewed_candidates||0)+' / '+submitted+'件 · 処理未完了 '+incomplete+'件 · 判断保留 '+held+'件 · 担当未確定 '+attribution.length+'件 · 割合の分母 '+Number(r.pairs||0)+'質疑'+(validDuration(r.elapsedSeconds)&&!cachedResult(r)?' · '+r.elapsedSeconds+'秒':'')+'</p>':reviewed?'<p class="caveat">'+(typeof r.retrieved_cases==='number'?'取得質疑 '+Number(r.retrieved_cases)+'件 · ':'')+'候補 '+Number(r.reviewed_candidates||0)+'件を確認 · '+Number(r.pairs||0)+'件を採用'+(validDuration(r.elapsedSeconds)&&!cachedResult(r)?' · '+r.elapsedSeconds+'秒':'')+'</p>':'';
 if(reviewed&&incomplete&&!shares.length&&!attribution.length){
  title='判定が未完了で、担当候補はまだ絞れません';
  note='判定を終えた分では関連答弁を確認できませんでした。未完了分は不採用に含めていません。';
 }
 if(related.length&&!attribution.length){
  title='直接の答弁は未確認です。関連する発言があります';
  note='同じ名称が含まれる答弁を参考に表示しています。質問案への回答や正式な所管を確認した件数には含めません。';
 }
 if(matches.length){
  title='原文検索の候補 '+matches.length+'件';
  note='国会で誰がどう答えたかを原文で確認できます。省庁別の割合は未表示です。';
 }
 const unresolved=Math.max(0,Number(r.uncertain_candidates||0)-Number(r.context_pending_candidates||0));
 const analyzedAt=Date.parse(r.analyzed_at||'');
 const saved=reviewed&&cachedResult(r)?'<p class="caveat">保存済みの結果を表示しています'+(Number.isFinite(analyzedAt)?'（'+escape(new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(analyzedAt)))+' 検索）':'')+(r.assessment_partial||r.partial||unresolved?'。保留のある結果は短時間だけ再利用します。</p>':'。同じ質問の結果は最大24時間再利用します。</p>'):'';
 const engineMismatch=typeof r.routing_version==='string'&&/^\d{8}-\d{1,3}$/.test(r.routing_version)&&r.routing_version!=='20261222-94';
 const engineNotice=engineMismatch?'<p class="error" role="status">判定APIが旧版（'+escape(r.routing_version)+'）で、画面の最新版（20261222-94）と一致していません。新しい監査機能が有効でない可能性があります。Cloudflare側の配備を確認してください。</p>':'';
 const limitedNotice=Array.isArray(r.review_diagnostics)&&r.review_diagnostics.some(row=>row?.error==='model_output_limit')?'<p class="error">AIの出力上限に達した組があります。未完了の候補は下の原文から確認できます。</p>':'';
 const incompleteNotice=r.assessment_partial?'<p class="error" role="status">一部のAI判定が未完了です。関連する答弁の取りこぼしがあり、未完了分は集計から除外しています。</p>':shares.length&&unresolved?'<p class="caveat" role="status">判定を保留した候補が '+unresolved+'件あります。以下の割合には含めていません。</p>':'';
 const shareHtml=shares.length?'<div class="shares">'+shares.map((s,i)=>'<div class="share"><div class="shareline"><strong><em>'+String(i+1).padStart(2,'0')+'</em>'+escape(s.ministry)+'</strong><b>'+s.percent+'%</b></div><div class="track"><div style="width:'+s.percent+'%"></div></div><small>根拠 '+s.count+'件</small></div>').join('')+'</div>':'';
 const acceptedHtml=evidence.length?'<div class="examples"><h3>採用した質疑</h3>'+evidence.map(evidenceCard).join('')+'</div>':'';
 const attributionHtml=attribution.length?'<div class="examples"><h3>関連する質疑（担当区分は未確定）</h3><p class="caveat">答弁者が兼務しており、省庁別の割合には算入していません。</p>'+attribution.map(evidenceCard).join('')+'</div>':'';
 const pendingHtml=pending.length?'<div class="examples"><h3>確認が必要な質疑の候補</h3><p class="caveat">関連性が未判定、または判断に文脈が足りない候補です。表示された所属は実際の答弁者の所属で、担当を確定した結果ではありません。</p>'+pending.slice(0,24).map(evidenceCard).join('')+'</div>':'';
 const rejects=reviewed&&Array.isArray(r.rejected_evidence)?r.rejected_evidence.slice(0,24):[];
 const rejectedHtml=rejects.length?'<details class="examples"><summary>不採用と判断した候補の確認（'+Number(r.rejected_candidates||rejects.length)+'件中'+rejects.length+'件）</summary><p class="caveat">AIが関連性なしと判断した質疑です。判定の誤りや取りこぼしを検証するため、原文・所属・不採用理由を表示します。採用件数や割合には含めていません。</p>'+rejects.map(evidenceCard).join('')+'</details>':'';
 $('results').hidden=false;
 // Counts and error categories only: no prompts, generated text or secrets.
 const rows=diagnosticRows(r.review_diagnostics),diagnostic=diagnosticText(r,rows);
 $('results').setAttribute('data-review-diagnostics',JSON.stringify(rows));
 $('results').innerHTML=engineNotice+limitedNotice+incompleteNotice+'<div class="heading"><div><p class="eyebrow">分析結果</p><h2>'+title+'</h2></div><span>'+count+'</span></div>'+shareHtml+stats+saved+timingSection(r)+diagnosticSection(diagnostic)+'<p class="caveat">'+note+'</p>'+acceptedHtml+attributionHtml+sourceMatchSection(matches)+decisionSourceSection(related)+pendingHtml+rejectedHtml+'<div id="law-results">'+lawSection(r)+'</div>'+(r.search_limited?'<p class="caveat">取得件数の上限に達しました。確認できた一部の事例です。</p>':'')+(r.assessment_partial?'<p class="caveat">未完了分は不採用件数に含めていません。</p>':'')+(r.unreviewed_candidates?'<p class="caveat">ほかに未判定の候補が '+Number(r.unreviewed_candidates)+'件あります。</p>':'')+(r.partial?'<p class="caveat">一部の会議録を取得できませんでした。</p>':'');
 bindDiagnosticCopy(diagnostic);

}
$("question").addEventListener("input",e=>$("length").textContent=e.target.value.length+" / 1200字");
let latestRequest=0;
$("form").addEventListener("submit",async e=>{
 e.preventDefault();const input=$("question").value.trim();
 if(input.length<12){$("message").textContent="質問案をもう少し具体的に入力してください。";$("message").className="error";$("message").hidden=false;return}
 const requestId=++latestRequest;
 $("submit").disabled=true;$("submit").textContent="会議録を調べています…";$("results").hidden=true;$("message").className="";$("message").hidden=false;$("message").textContent="関連する会議録を検索し、質問と答弁の文脈を確認しています。";
 try{
  const result=await analyze(input);render(result);$("message").hidden=true;
  result.lawTask.then(data=>{
   if(requestId!==latestRequest)return;
   const target=$("law-results");
   if(target)target.innerHTML=lawSection({...result,laws:data.matches||[],lawTruncated:!!data.truncated,lawError:!!data.error});
  });
 }catch(err){$("message").className="error";$("message").textContent="会議録を取得できませんでした。中継APIまたは通信状況を確認して再試行してください。詳細："+(err?.message||"不明なエラー")}
 finally{$("submit").disabled=false;$("submit").textContent="担当候補を調べる"}
});

